package dto

import "queuelab/internal/entity"

type RegisterRequest struct {
	Name     string `json:"name"`
	Email    string `json:"email"`
	Password string `json:"password"`
}

type UserResponse struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Role string `json:"role"`
}

func UserFromEntity(user entity.User) UserResponse {
	return UserResponse{ID: user.ID, Name: user.Name, Role: user.Role}
}
